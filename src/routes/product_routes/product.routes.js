import { Router } from "express";
import { readCatalogueUpload, publishCatalogueProduct } from '../../controllers/catalog_controllers/catalog-publish.controller.js';
import { getAllProducts,createProduct, deleteProduct } from '../../controllers/product_controllers/product.controllers.js'; 
import { authenticate, authorize } from '../../middlewares/authentication_middleware/authentication.middleware.js';

import { upload } from "../../middlewares/multer.middleware.js"


import { browserMutation } from '../../middlewares/authentication_middleware/browser-security.middleware.js';

const router = Router()
router.use(browserMutation);
router.post('/publish', authenticate, authorize(true), readCatalogueUpload, publishCatalogueProduct);

// get product route (GET request)
router.get('/all', authenticate, authorize(true), getAllProducts);

// Create product route (POST request)


router.post('/create', authenticate, authorize(true), 


upload.fields([
    {
        name: "images",
        maxCount: 5
    },
   
]), 


createProduct);



// Delete product route (DELETE request)
router.delete('/delete/:id', authenticate, authorize(true), deleteProduct);

// // Update product route (PUT request)
// router.put('/:id', updateProduct);

// Test route to check if the server is running
router.get('/test', authenticate, authorize(true), (req, res) => {
    res.send('Server is running');
});

export default router;
